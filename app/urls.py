from django.urls import path
from . import views

urlpatterns = [
    path('', views.index, name='index'),
    path('room/<str:room_name>/', views.room, name='room'),
    path('video/<str:filename>', views.stream_video, name='stream_video'),
    path('api/videos/', views.video_list, name='video_list'),
]
